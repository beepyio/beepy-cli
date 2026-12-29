// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/program.js";
import { fakeRuntime, json, keyInfo, LIVE_KEY, problem, recordingIo } from "./helpers.js";

const ASK_ID = "0193f0a9-1111-7aaa-8bbb-000000000001";
const RUNS = "./deploy.sh --env production";
const WHERE = "api-prod · /srv/api";
const YES = { confirm: { options: ["approve"] } };
const NO = { confirm: { options: ["deny"] } };
const NOT_SENT = {
  runs_kind: null,
  about: null,
  where: null,
  changes: null,
  checks: null,
  permanent: false,
  tied: false,
  hidden_parts: 0,
  replaces: null,
};

type Fields = Record<string, unknown>;

/** The API: the ask comes back as it was sent, changed by `created`, and the wait gives it answered, changed by `end`. */
function setup(
  o: {
    created?: (ask: Fields) => Fields;
    end?: (ask: Fields) => Fields;
    answers?: object;
    cancel?: () => Response;
  } = {},
) {
  const sent: Fields[] = [];
  const paths: string[] = [];
  let ask: Fields = {};
  const { rt, dir } = fakeRuntime({
    env: { BEEPY_API_KEY: LIVE_KEY, TZ: "UTC" },
    api: async (request) => {
      const path = new URL(request.url).pathname;
      paths.push(`${request.method} ${path}`);
      if (path === "/v1/key")
        return json(
          200,
          keyInfo({ channels: [{ id: "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99", name: "Deploys" }] }),
        );
      if (path === "/v1/asks") {
        const body = (await request.json()) as Fields;
        sent.push(body);
        const details = body.details as Fields | undefined;
        ask = {
          id: ASK_ID,
          channel_id: "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99",
          title: body.title,
          questions: body.questions,
          status: "pending",
          answer: null,
          expires_at: "2026-12-09T14:52:00Z",
          created_at: "2026-12-09T14:42:00Z",
          ...(details === undefined ? {} : { details: { ...NOT_SENT, ...details } }),
        };
        ask = o.created?.(ask) ?? ask;
        return json(201, ask);
      }
      if (path === `/v1/asks/${ASK_ID}/wait`) {
        const answer = {
          answers: o.answers ?? YES,
          answered_by: { first_name: "Dana", last_name: "Whitfield" },
          answered_at: "2026-12-09T14:43:12Z",
        };
        const ended = { ...ask, status: "answered", answer };
        return json(200, o.end?.(ended) ?? ended);
      }
      if (request.method === "DELETE")
        return o.cancel?.() ?? json(200, { ...ask, status: "cancelled" });
      return problem(404, "not_found", "Not found.");
    },
  });
  const call = async (...args: string[]) => {
    const io = recordingIo();
    const code = await run(["ask", ...args], io, rt);
    return { code, out: io.stdout(), err: io.stderr() };
  };
  return { rt, dir, sent, paths, call };
}

const CONFIRM = ["--confirm", "Deploy?"];

describe("an ask without the new flags", () => {
  it("sends, prints and exits as before", async () => {
    const api = setup();
    const { code, out, err } = await api.call(...CONFIRM, "Text", "--idempotency-key", "k-1");
    expect(code).toBe(0);
    expect(JSON.stringify(api.sent[0])).toBe(
      '{"title":"Deploy?","text":"Text","questions":[{"key":"confirm","options":[' +
        '{"key":"approve","label":"Approve","recommended":true},' +
        '{"key":"deny","label":"Deny","recommended":false}],"multi":false,"allow_text":false}],' +
        '"expires_in":600,"kind":"other"}',
    );
    expect(out).toBe("✓ Approved by Dana Whitfield after 1m 12s\n");
    expect(err).toBe(
      "? Deploy?\n  Sent to Hugsy › #Deploys · Approve or Deny in Beepy\n" +
        "... Waiting for an answer (up to 10m)\n",
    );
    expect(api.paths).toEqual(["GET /v1/key", "POST /v1/asks", `GET /v1/asks/${ASK_ID}/wait`]);
  });
});

describe("beepy ask --runs", () => {
  it("sends the command letter for letter with what stands beside it", async () => {
    const api = setup();
    const runs = "./migrate.sh \\\n\t--env  production ";
    const { code } = await api.call(
      ...[...CONFIRM, "--runs", runs, "--where", WHERE, "--changes", " 2 tables\n"],
      ...["--checks", "14 passed", "--about", "Adds the index", "--permanent", "--data", '{"a":1}'],
    );
    expect(code).toBe(0);
    expect(api.sent[0]).toMatchObject({
      details: {
        runs,
        runs_kind: "command",
        about: 'Beepy compared no files. Sender says: "Adds the index"',
        where: `Sender says: "${WHERE}"`,
        changes: 'Sender says: "2 tables"',
        checks: 'Sender says: "14 passed"',
        permanent: true,
        tied: false,
        hidden_parts: 0,
      },
      body: '{"a":1}',
    });
    expect(api.sent[0]).not.toHaveProperty("text");
  });

  it("says that nothing was compared, and when what it hides may be no secret", async () => {
    const api = setup();
    await api.call(...CONFIRM, "--runs", "./deploy.sh");
    await api.call(...CONFIRM, "--runs", "./deploy.sh --rotate-token production");
    expect(api.sent.map((ask) => (ask.details as Fields).about)).toEqual([
      "Beepy compared no files.",
      "Beepy cannot check a part of it. Beepy compared no files.",
    ]);
  });

  it("shows the command and its hidden secrets, and never the secret itself", async () => {
    const secret = "hunter".repeat(2);
    const argv = [...CONFIRM, "--runs", `DB_PASSWORD=${secret} ./x`, "--about", `token: ${secret}`];
    const api = setup();
    const { code, out, err } = await api.call(...argv);
    expect(code).toBe(0);
    expect(api.sent[0]?.details).toMatchObject({
      runs: "DB_PASSWORD=… ./x",
      about: 'Beepy compared no files. Sender says: "token: …"',
      hidden_parts: 1,
    });
    expect(err).toContain("  Runs: DB_PASSWORD=… ./x\n  1 secret hidden\n");
    const dry = await api.call(...argv, "--dry-run");
    expect(dry.code).toBe(4);
    const all = [out, err, dry.out, dry.err, JSON.stringify(api.sent)].join("\n");
    expect(all).not.toContain(secret);
  });

  it("works for a choice too, and prints only the answer", async () => {
    const api = setup({ answers: { answer: { options: ["eu"] } } });
    const options = ["--option", "eu=Europe", "--option", "us=America", "--wait"];
    const { code, out } = await api.call("Where?", ...options, "--runs", RUNS);
    expect([code, out]).toEqual([0, "eu\n"]);
  });

  it("exits 5 on Deny", async () => {
    expect((await setup({ answers: NO }).call(...CONFIRM, "--runs", RUNS)).code).toBe(5);
  });

  it("--data takes a file, also without --runs", async () => {
    const api = setup();
    const file = join(api.dir, "x.diff");
    writeFileSync(file, "--- a\n+++ b\n@@ -1 +1 @@\n");
    expect((await api.call(...CONFIRM, "--data", `@${file}`)).code).toBe(0);
    expect(api.sent[0]).toMatchObject({ body: "--- a\n+++ b\n@@ -1 +1 @@\n" });
    expect(api.sent[0]).not.toHaveProperty("details");
    const missing = await api.call(...CONFIRM, "--data", `@${file}.no`);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("Could not read the --data file.");
  });
});

describe("an ask that does not show what was sent", () => {
  const detailsWith = (over: object) => (ask: Fields) => ({
    ...ask,
    details: { ...(ask.details as object), ...over },
  });
  const without = (ask: Fields) =>
    Object.fromEntries(Object.entries(ask).filter(([name]) => name !== "details"));

  it("an API that does not know the command yet: canceled, exit 1, and it says so", async () => {
    const api = setup({ created: without });
    const { code, out, err } = await api.call(...CONFIRM, "--runs", RUNS);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe(
      "✗ This Beepy API cannot show the command yet; the ask is void.\n" +
        `  The ask is no longer open in Beepy: ${ASK_ID}\n`,
    );
    expect(api.paths).toEqual(["GET /v1/key", "POST /v1/asks", `DELETE /v1/asks/${ASK_ID}`]);
    const asJson = await api.call(...CONFIRM, "--runs", RUNS, "--json");
    expect(asJson.code).toBe(1);
    expect(JSON.parse(asJson.out)).toMatchObject({
      code: "details_not_supported",
      ask_id: ASK_ID,
      ask: { status: "cancelled" },
    });
  });

  it("says that the ask may still be open when the cancel fails", async () => {
    const cancel = () => problem(403, "insufficient_scope", "No.");
    const { code, err } = await setup({ created: without, cancel }).call(
      ...CONFIRM,
      "--runs",
      RUNS,
      "--no-wait",
    );
    expect(code).toBe(1);
    expect(err).toContain(`The ask was sent and may still be open in Beepy: ${ASK_ID}`);
  });

  it("another command, place or fact right after creating: exit 1", async () => {
    for (const over of [{ runs: "./other.sh" }, { where: "stage" }, { permanent: true }]) {
      const api = setup({ created: detailsWith(over) });
      const { code, err } = await api.call(...CONFIRM, "--runs", RUNS, "--where", WHERE);
      expect(code).toBe(1);
      expect(err).toContain("Beepy does not show the command as it was sent; the ask is void.");
      expect(api.paths).toContain(`DELETE /v1/asks/${ASK_ID}`);
    }
  });

  const ends: [string, (ask: Fields) => Fields][] = [
    ["no details", without],
    ["another command", detailsWith({ runs: `${RUNS} ` })],
    ["another place", detailsWith({ where: null })],
    ["a newer ask", (ask) => ({ ...ask, changed: { at: "x", now: null, ask_id: ASK_ID } })],
  ];
  it.each(ends)("a yes that comes back with %s is none: exit 1", async (_name, end) => {
    const choice = ["Where?", "--option", "eu=Europe", "--option", "us=America", "--wait"];
    for (const [args, answers] of [
      [CONFIRM, YES],
      [CONFIRM, NO],
      [choice, { answer: { options: ["eu"] } }],
    ] as const) {
      const { code, out, err } = await setup({ end, answers }).call(
        ...args,
        ...["--runs", RUNS, "--where", WHERE],
      );
      expect(code).toBe(1);
      expect(out + err).toContain("does not show the command that was sent");
      expect(out).not.toContain("eu");
    }
  });
});

describe("wrong use exits 64 before any call", () => {
  const wrong: [string[], string][] = [
    [["--where", "prod"], "--where needs the command it is about: --runs"],
    [["--permanent"], "--permanent needs the command it is about: --runs"],
    [["--runs", ""], "--runs is empty."],
    [["--runs", " \n"], "--runs is empty."],
    [["--runs", "x".repeat(4_001)], "has 4001 characters as it is shown; an ask takes up to 4000."],
    [["--runs", "ls \u202egnp.exe"], "(\\u202e)"],
    [["--runs", "ls\u200b"], "(\\u200b)"],
    [["--runs", "ls\u00a0-a"], "(\\u00a0)"],
    [["--runs", "ls\u3000-a"], "(\\u3000)"],
    [["--runs", "ls\u001b[2K"], "(\\u001b)"],
    [["--runs", "ls\rrm"], "(\\u000d)"],
    [["--runs", "ls\u{e0041}"], "(\\u{e0041})"],
    [["--runs", RUNS, "--where", ""], "--where takes one line"],
    [["--runs", RUNS, "--changes", "a\nb"], "--changes takes one line"],
    [["--runs", RUNS, "--checks", "a\u200bb"], "--checks takes one line"],
    [["--runs", RUNS, "--about", "x".repeat(201)], "--about takes up to 185 characters."],
    [["--runs", RUNS, "--body", "more"], "With a command Beepy writes the text"],
    [["Text", "--runs", RUNS], "With a command Beepy writes the text"],
    [["--body", "-", "--data", "-"], "Only one of --body and --data can read stdin"],
    [["--runs", `./x ${"TOKEN=a ".repeat(51)}`], "--runs seems to hold a secret"],
  ];
  it.each(wrong)("%j", async (args, text) => {
    const api = setup();
    const { code, err } = await api.call(...CONFIRM, ...args);
    expect(code).toBe(64);
    expect(err).toContain(text);
    expect(api.paths).toEqual([]);
  });

  it("a secret that cannot be hidden safely, without a word of it", async () => {
    const api = setup();
    const secret = "hunter".repeat(2);
    for (const flags of [
      ["--runs", `TOKEN="$(${secret} | sh)" ./deploy.sh`],
      ["--runs", RUNS, "--where", `password="${secret} x"`],
    ])
      for (const more of [[], ["--json"], ["--dry-run"], ["--debug"]]) {
        const { code, out, err } = await api.call(...CONFIRM, ...flags, ...more);
        expect(code).toBe(64);
        expect(out + err).toContain("seems to hold a secret");
        expect(out + err).not.toContain(secret);
      }
    expect(api.paths).toEqual([]);
  });
});
