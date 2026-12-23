// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import type { Child } from "../src/core/runtime.js";
import { ExitCode } from "../src/core/exit-codes.js";
import { run } from "../src/program.js";
import { fakeRuntime, LIVE_KEY, recordingIo, storeKey } from "./helpers.js";

const CHANNEL = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
const POST_ID = "0193f0a9-4d2e-7c11-b0a1-6f5e4d3c2b1a";
const API = "https://api.beepy.io";

interface Printed {
  readonly dry_run: boolean;
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | null>;
  readonly body: Record<string, unknown> | null;
  readonly channel_name?: string;
  readonly ignored_tags?: readonly { tag: string; reason: string }[];
  readonly then?: readonly { method: string; path: string }[];
}

/** A machine with no key unless one is given, an API that must never be called, and a command that must never run. */
function offline(env: Record<string, string> = {}, stdin?: string) {
  const spawned: (readonly string[])[] = [];
  const machine = fakeRuntime({
    api: () => {
      throw new Error("a dry run must not call the API");
    },
    spawn: (argv): Child => {
      spawned.push(argv);
      return { exited: Promise.resolve({ code: 0, signal: null }), kill: () => undefined };
    },
    ...(stdin === undefined
      ? {}
      : { stdinIsTTY: false, stdinIsPiped: true, readStdin: () => Promise.resolve(stdin) }),
    env,
  });
  return { ...machine, spawned };
}

async function dryJson(argv: string[], env: Record<string, string> = {}) {
  const m = offline(env);
  const io = recordingIo();
  const [command = "", ...rest] = argv;
  const code = await run([command, "--dry-run", "--json", ...rest], io, m.rt);
  expect(m.requests).toHaveLength(0);
  return { code, printed: JSON.parse(io.stdout()) as Printed, stderr: io.stderr(), ...m };
}

describe("send --dry-run", () => {
  it("prints the request with the key masked and sends nothing", async () => {
    const m = offline({ BEEPY_API_KEY: LIVE_KEY });
    const io = recordingIo();
    const code = await run(
      ["send", "Deploy done", "web is live", "--tone", "success", "--dry-run"],
      io,
      m.rt,
    );
    expect(code).toBe(0);
    expect(m.requests).toHaveLength(0);
    const out = io.stdout();
    expect(out).toContain("Dry run: nothing was sent.\n");
    expect(out).toContain(`POST ${API}/v1/posts\n`);
    expect(out).toContain("Authorization: Bearer bpy_live_…x7Qd (BEEPY_API_KEY)\n");
    expect(out).toMatch(/Idempotency-Key: [0-9a-f-]{36}\n/);
    expect(out).toContain("Content-Type: application/json\n");
    expect(out).toContain(
      JSON.stringify({ title: "Deploy done", text: "web is live", tone: "success" }, null, 2),
    );
    expect(out + io.stderr()).not.toContain(LIVE_KEY);
    expect(io.stderr()).toContain("  No channel named: the key's default, or its only channel.\n");
  });

  it("--json prints the request as one object: every option in the body, a channel id as is", async () => {
    const { code, printed, stderr } = await dryJson(
      [
        "send",
        "Disk 91 %",
        "--channel",
        CHANNEL.toUpperCase(),
        "--priority",
        "urgent",
        "--tag",
        "disk",
        "--url",
        "https://grafana.example.com/d/1",
        "--event",
        "disk.full",
        "--collapse-key",
        "disk:db-1",
        "--expires-in",
        "2h",
        "--body",
        '{"used":91}',
        "--idempotency-key",
        "nightly-42",
      ],
      { BEEPY_API_KEY: LIVE_KEY },
    );
    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(printed).toEqual({
      dry_run: true,
      method: "POST",
      url: `${API}/v1/posts`,
      headers: {
        Authorization: "Bearer bpy_live_...x7Qd",
        "Idempotency-Key": "nightly-42",
        "Content-Type": "application/json",
        "User-Agent": expect.stringMatching(
          /^beepy-cli\/\S+ beepy-sdk-ts\/\S+ node\/\d+\.\d+$/,
        ) as unknown,
      },
      body: {
        title: "Disk 91 %",
        channel_id: CHANNEL,
        priority: "urgent",
        url: "https://grafana.example.com/d/1",
        event: "disk.full",
        tags: ["disk"],
        collapse_key: "disk:db-1",
        expires_in: 7200,
        body: '{"used":91}',
      },
    });
  });

  it("needs no key: the Authorization header is empty and the exit is still 0", async () => {
    const { code, printed } = await dryJson(["send", "Hi"]);
    expect(code).toBe(0);
    expect(printed.headers.Authorization).toBeNull();

    const m = offline();
    const io = recordingIo();
    expect(await run(["send", "Hi", "--dry-run"], io, m.rt)).toBe(0);
    expect(io.stdout()).toContain(
      "Authorization: none (no key here: beepy login or BEEPY_API_KEY)\n",
    );
    expect(m.requests).toHaveLength(0);
  });

  it("shows a key stored on this computer masked, with where it is kept", async () => {
    const m = offline();
    await storeKey(m.rt, API, LIVE_KEY, { key_id: "k1", made_by_login: true });
    const io = recordingIo();
    expect(await run(["send", "Hi", "--dry-run"], io, m.rt)).toBe(0);
    expect(io.stdout()).toContain("Authorization: Bearer bpy_live_…x7Qd (macOS Keychain)\n");
    expect(io.stdout()).not.toContain(LIVE_KEY);
    expect(m.requests).toHaveLength(0);
  });

  it("names a channel given by name: it is looked up only when the post is sent", async () => {
    const { printed, stderr } = await dryJson(["send", "Hi", "--channel", " Deploys "]);
    expect(printed.body).toEqual({ title: "Hi" });
    expect(printed.channel_name).toBe("Deploys");
    expect(stderr).toBe("");

    const m = offline();
    const io = recordingIo();
    await run(["send", "Hi", "--channel", "Deploys", "--dry-run"], io, m.rt);
    expect(io.stderr()).toContain(
      'Channel "Deploys" (from --channel) is looked up by name when this is sent.',
    );
  });

  it("warns about tags the API would drop, keeps them in the body and still exits 0", async () => {
    const tags = ["a", "b", "B", " b ", "c", "Bad Tag!"].flatMap((tag) => ["--tag", tag]);
    const { code, printed } = await dryJson(["send", "Hi", ...tags]);
    expect(code).toBe(0);
    expect(printed.body?.tags).toEqual(["a", "b", "B", " b ", "c", "Bad Tag!"]);
    expect(printed.ignored_tags).toEqual([{ tag: "Bad Tag!", reason: "invalid" }]);

    const m = offline();
    const io = recordingIo();
    expect(await run(["send", "Hi", "--tag", "Bad Tag!", "--dry-run"], io, m.rt)).toBe(0);
    expect(io.stderr()).toContain('Tag "Bad Tag!" left out');
  });

  it.each([
    { command: ["send"], valid: ExitCode.Ok },
    { command: ["ask", "--confirm"], valid: ExitCode.AskOpen },
  ])(
    "$command refuses more than 5 different tags with exit 64, in --dry-run and --json too",
    async ({ command, valid }) => {
      const tags = ["a", "b", "c", "d", "e", "f"].flatMap((tag) => ["--tag", tag]);
      const args = [...command, "Hi", ...tags];
      const plain = recordingIo();
      expect(await run([...args, "--dry-run"], plain, offline().rt)).toBe(ExitCode.Usage);
      expect(plain.stdout()).toBe("");
      expect(plain.stderr()).toContain("Up to 5 tags (--tag) are taken, not 6.");
      const json = recordingIo();
      expect(await run(["--json", ...args, "--dry-run"], json, offline().rt)).toBe(ExitCode.Usage);
      expect(JSON.parse(json.stdout())).toEqual({
        code: "tags_too_many",
        title: "Up to 5 tags (--tag) are taken, not 6.",
      });
      const repeats = ["a", "A", "b", "c", "d", "e"].flatMap((tag) => ["--tag", tag]);
      expect(
        await run([...command, "Hi", ...repeats, "--dry-run"], recordingIo(), offline().rt),
      ).toBe(valid);
    },
  );

  it("reads stdin as a real send does: its first line is the title", async () => {
    const m = offline({}, "Backup failed\ndisk full\n");
    const io = recordingIo();
    expect(await run(["send", "--dry-run", "--json"], io, m.rt)).toBe(0);
    expect((JSON.parse(io.stdout()) as Printed).body).toEqual({
      title: "Backup failed",
      text: "disk full",
    });
  });

  it.each([
    [["send", "x".repeat(201)], "The title has 201 characters; it takes up to 200."],
    [["send", "Hi", "y".repeat(1001)], "The text has 1001 characters; it takes up to 1000."],
    [["send", "Hi", "--event", "e".repeat(65)], "--event takes up to 64 characters."],
    [["send", "Hi", "--collapse-key", "k".repeat(129)], "--collapse-key takes up to 128"],
    [["send", "Hi", "--channel", " "], "--channel takes a channel ID, or a name of 1 to 60"],
    [["send", "Hi", "--channel", "n".repeat(61)], "--channel takes a channel ID, or a name"],
    [["send", "Hi", "--url", "http://x.example"], "--url needs an https address"],
    [["send", "Hi", "--expires-in", "9d"], "--expires-in takes 1m to 7d"],
    [
      ["send", "Hi", "--tone", "loud"],
      '--tone takes neutral, info, success, warning, error, not "loud".',
    ],
    [["send", "Hi", "--priority", "now"], '--priority takes low, normal, urgent, not "now".'],
  ])("exits 64 on a usage error, before anything: %j", async (argv, text) => {
    const m = offline({ BEEPY_API_KEY: LIVE_KEY });
    const io = recordingIo();
    expect(await run([...argv, "--dry-run"], io, m.rt)).toBe(64);
    expect(io.stdout()).toBe("");
    expect(io.stderr()).toContain(text);
    expect(m.requests).toHaveLength(0);
  });

  it("counts characters, not bytes: 200 emoji are a valid title", async () => {
    const { code } = await dryJson(["send", "🚀".repeat(200)]);
    expect(code).toBe(0);
  });

  it("puts the API address from BEEPY_API_URL in the URL", async () => {
    const { printed } = await dryJson(["send", "Hi"], { BEEPY_API_URL: "http://127.0.0.1:8155" });
    expect(printed.url).toBe("http://127.0.0.1:8155/v1/posts");
  });
});

describe("the new length checks hold without --dry-run too", () => {
  it("refuses a text over 1000 characters before reading the key or calling the API", async () => {
    const m = offline({ BEEPY_API_KEY: LIVE_KEY });
    const io = recordingIo();
    expect(await run(["send", "Hi", "y".repeat(1001)], io, m.rt)).toBe(64);
    expect(io.stderr()).toContain("Longer text fits in the body");
    expect(m.requests).toHaveLength(0);
  });
});

describe("resolve --dry-run", () => {
  it("prints the call without a body", async () => {
    const m = offline({ BEEPY_API_KEY: LIVE_KEY });
    const io = recordingIo();
    expect(await run(["resolve", POST_ID, "--dry-run"], io, m.rt)).toBe(0);
    expect(m.requests).toHaveLength(0);
    expect(io.stdout()).toContain(`POST ${API}/v1/posts/${POST_ID}/resolve\n`);
    expect(io.stdout()).not.toContain("Content-Type");
    expect(io.stderr()).toBe("");
  });

  it("--json gives a null body and no idempotency key (resolve is safe to repeat)", async () => {
    const { code, printed } = await dryJson(["resolve", POST_ID.toUpperCase()]);
    expect(code).toBe(0);
    expect(printed.url).toBe(`${API}/v1/posts/${POST_ID}/resolve`);
    expect(printed.body).toBeNull();
    expect(printed.headers["Idempotency-Key"]).toBeUndefined();
  });

  it("exits 64 for something that is not a post id", async () => {
    const m = offline();
    const io = recordingIo();
    expect(await run(["resolve", "nope", "--dry-run"], io, m.rt)).toBe(64);
    expect(io.stderr()).toContain('"nope" is not a post ID');
    expect(m.requests).toHaveLength(0);
  });
});

describe("ask --dry-run", () => {
  it("prints the ask with its question, and the wait that would follow", async () => {
    const m = offline({ BEEPY_API_KEY: LIVE_KEY });
    const io = recordingIo();
    const code = await run(
      ["ask", "Deploy to prod?", "--confirm", "--wait", "10m", "--dry-run"],
      io,
      m.rt,
    );
    // Nobody approves a dry run: `beepy ask --confirm --dry-run … && deploy` must not deploy.
    expect(code).toBe(ExitCode.AskOpen);
    expect(io.stderr()).toContain("Nobody approves a dry run, so the exit code is 4.");
    expect(m.requests).toHaveLength(0);
    expect(io.stdout()).toContain(`POST ${API}/v1/asks\n`);
    expect(io.stdout()).toContain('"key": "approve"');
    expect(io.stderr()).toContain(
      "Then GET /v1/asks/{ask_id}/wait until the answer comes, up to 10m.",
    );
  });

  it("--json: options, test answer and the then call", async () => {
    const { code, printed } = await dryJson([
      "ask",
      "Which region?",
      "--option",
      "eu=Europe",
      "--option",
      "us=United States",
      "--channel",
      CHANNEL,
      "--kind",
      "deploy",
      "--ref",
      "job-9",
      "--test-answer",
      "eu",
      "--wait",
    ]);
    expect(code).toBe(0);
    expect(printed.body).toMatchObject({
      title: "Which region?",
      channel_id: CHANNEL,
      kind: "deploy",
      ref: "job-9",
      questions: [
        {
          options: [
            { key: "eu", label: "Europe" },
            { key: "us", label: "United States" },
          ],
        },
      ],
    });
    expect(printed.body).toHaveProperty("test_outcome");
    expect(printed.then).toEqual([{ method: "GET", path: "/v1/asks/{ask_id}/wait" }]);
  });

  it("--confirm waits by default: the then call is there, and the exit code is 4", async () => {
    const { code, printed, stderr } = await dryJson(["ask", "Go?", "--confirm"]);
    expect(code).toBe(ExitCode.AskOpen);
    expect(printed.then).toEqual([{ method: "GET", path: "/v1/asks/{ask_id}/wait" }]);
    expect(stderr).toBe("");
  });

  it("has no then call with --no-wait, or without --wait on an --option ask (exit 0)", async () => {
    const noWait = await dryJson(["ask", "Go?", "--confirm", "--no-wait"]);
    expect(noWait.code).toBe(ExitCode.AskOpen);
    expect(noWait.printed.then).toBeUndefined();
    const options = await dryJson(["ask", "Where?", "--option", "a=A", "--option", "b=B"]);
    expect(options.code).toBe(ExitCode.Ok);
    expect(options.printed.then).toBeUndefined();
  });

  it.each([
    [["ask", "Go?"], "The question needs answers"],
    [["ask", "Go?", "--confirm", "--option", "a=A"], "--confirm is Approve / Deny only"],
    [["ask", "Go?", "--confirm", "--wait", "9d"], "--wait takes 1s to 7d"],
    [["ask", "Go?", "--confirm", "--kind", "Deploy!"], "--kind takes a-z 0-9 _ only"],
    [["ask", "Go?", "--confirm", "--test-answer", "maybe"], '--test-answer "maybe"'],
    [["ask", "x".repeat(201), "--confirm"], "The title has 201 characters"],
    [["ask", "Go?", "--confirm", "--channel", ""], "--channel takes a channel ID"],
  ])("exits 64 on a usage error: %j", async (argv, text) => {
    const m = offline({ BEEPY_API_KEY: LIVE_KEY });
    const io = recordingIo();
    expect(await run([...argv, "--dry-run"], io, m.rt)).toBe(64);
    expect(io.stderr()).toContain(text);
    expect(m.requests).toHaveLength(0);
  });
});

describe("run --dry-run", () => {
  it("does not run the command; prints the start call and names the end call", async () => {
    const m = offline({ BEEPY_API_KEY: LIVE_KEY });
    const io = recordingIo();
    const code = await run(
      ["run", "--title", "Nightly backup", "--dry-run", "--", "./backup.sh", "--full"],
      io,
      m.rt,
    );
    expect(code).toBe(0);
    expect(m.spawned).toHaveLength(0);
    expect(m.requests).toHaveLength(0);
    expect(io.stdout()).toContain(`POST ${API}/v1/runs\n`);
    expect(io.stdout()).toContain('"title": "Nightly backup"');
    expect(io.stderr()).toContain(
      "The command is not run; at its end: POST /v1/runs/{run_id}/end.",
    );
  });

  it("--json: the default title, a run key and channel, priority and url", async () => {
    const { code, printed, spawned } = await dryJson([
      "run",
      "--channel",
      CHANNEL,
      "--priority",
      "low",
      "--url",
      "https://ci.example.com/1",
      "--run-key",
      "github:acme/api:9912",
      "--",
      "npm",
      "run",
      "deploy",
      "--token=abc",
    ]);
    expect(code).toBe(0);
    expect(spawned).toHaveLength(0);
    expect(printed.body).toEqual({
      run_key: "github:acme/api:9912",
      title: "npm run deploy",
      url: "https://ci.example.com/1",
      priority: "low",
      channel_id: CHANNEL,
    });
    expect(printed.then).toEqual([{ method: "POST", path: "/v1/runs/{run_id}/end" }]);
  });

  it("makes a random run key when none is given", async () => {
    const { printed } = await dryJson(["run", "--", "make"]);
    expect(printed.body?.run_key).toMatch(/^cli-[0-9a-f]{24}$/);
  });

  it.each([
    [["run", "--tail", "0", "--", "make"], "--tail takes a number of lines"],
    [["run", "--run-key", CHANNEL, "--", "make"], "--run-key takes"],
    [["run", "--title", "", "--", "make"], "--title takes 1 to 200 characters."],
    [["run", "--channel", "n".repeat(61), "--", "make"], "--channel takes a channel ID"],
    [["run", "--url", "ftp://x", "--", "make"], "--url needs an https address"],
  ])("exits 64 on a usage error and runs nothing: %j", async (argv, text) => {
    const m = offline({ BEEPY_API_KEY: LIVE_KEY });
    const io = recordingIo();
    const at = argv.indexOf("--");
    const withFlag = [...argv.slice(0, at), "--dry-run", ...argv.slice(at)];
    expect(await run(withFlag, io, m.rt)).toBe(64);
    expect(io.stderr()).toContain(text);
    expect(m.spawned).toHaveLength(0);
    expect(m.requests).toHaveLength(0);
  });
});

describe("dry-run output on a terminal", () => {
  it("uses colour, and none with NO_COLOR", async () => {
    const coloured = recordingIo(true);
    await run(["send", "Hi", "--dry-run"], coloured, offline({ COLORTERM: "truecolor" }).rt);
    expect(coloured.stdout()).toContain("\x1b[");

    const plain = recordingIo(true);
    await run(["send", "Hi", "--dry-run"], plain, offline({ NO_COLOR: "1" }).rt);
    expect(plain.stdout()).not.toContain("\x1b[");
    expect(plain.stdout()).toContain("Dry run: nothing was sent.");
  });

  it("prints a title with escape codes as JSON text, never raw", async () => {
    const m = offline();
    const io = recordingIo(true);
    await run(["send", "Hi \x1b[31mred", "--dry-run"], io, m.rt);
    expect(io.stdout()).toContain('"title": "Hi \\u001b[31mred"');
  });
});

describe("the dry run prints what the real call sends", () => {
  it.each([
    [
      [
        "send",
        "Disk 91 %",
        "low space",
        "--channel",
        CHANNEL,
        "--tag",
        "disk",
        "--tone",
        "warning",
      ],
    ],
    [["ask", "Go?", "--confirm", "--channel", CHANNEL, "--kind", "deploy", "--expires-in", "30m"]],
    [["run", "--channel", CHANNEL, "--run-key", "job-7", "--priority", "urgent", "--", "make"]],
  ])("same method, URL and body: %j", async (argv) => {
    const [command = "", ...rest] = argv;
    const dry = offline({ BEEPY_API_KEY: LIVE_KEY });
    const io = recordingIo();
    await run([command, "--dry-run", "--json", ...rest], io, dry.rt);
    const printed = JSON.parse(io.stdout()) as Printed;

    const real = fakeRuntime({
      api: () => new Response(null, { status: 404 }),
      env: { BEEPY_API_KEY: LIVE_KEY },
    });
    await run([command, "--json", ...rest], recordingIo(), real.rt);
    const sent = real.requests[0];
    expect(sent).toBeDefined();
    expect(`${sent?.method ?? ""} ${sent?.url ?? ""}`).toBe(`${printed.method} ${printed.url}`);
    expect(await sent?.json()).toEqual(printed.body);
    for (const name of ["User-Agent", "Content-Type"]) {
      expect(sent?.headers.get(name)).toBe(printed.headers[name]);
    }
    expect(sent?.headers.get("Idempotency-Key")).toMatch(/.+/);
  });
});

describe("resolve: the dry run prints what the real call sends", () => {
  it("same method and URL, no body and no Content-Type", async () => {
    const io = recordingIo();
    await run(["resolve", "--dry-run", "--json", POST_ID], io, offline().rt);
    const printed = JSON.parse(io.stdout()) as Printed;
    const real = fakeRuntime({
      api: () => new Response(null, { status: 404 }),
      env: { BEEPY_API_KEY: LIVE_KEY },
    });
    await run(["resolve", "--json", POST_ID], recordingIo(), real.rt);
    const sent = real.requests[0];
    expect(`${sent?.method ?? ""} ${sent?.url ?? ""}`).toBe(`${printed.method} ${printed.url}`);
    expect(await sent?.text()).toBe("");
    expect(sent?.headers.get("Content-Type")).toBeNull();
    expect(printed.headers["Content-Type"]).toBeUndefined();
  });
});
