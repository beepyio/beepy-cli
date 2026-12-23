// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Post, PostWriteResult } from "@beepyio/sdk";
import { describe, expect, it } from "vitest";
import { messages } from "../src/i18n/index.js";
import { run } from "../src/program.js";
import {
  fakeRuntime,
  json,
  keyInfo,
  LIVE_KEY,
  problem,
  recordingIo,
  type Handler,
} from "./helpers.js";

const PAYMENTS = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
const DEPLOYS = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a98";
const POST_ID = "0193f0a9-4d2e-7c11-b0a1-6f5e4d3c2b1a";
const ONE_CHANNEL = keyInfo({ channels: [{ id: PAYMENTS, name: "Payments" }] });

function basePost(over: Partial<Post> = {}): Post {
  return {
    id: POST_ID,
    channel_id: PAYMENTS,
    is_test: false,
    sender: { type: "api_key", id: "0193e000-0000-7000-8000-00000000c101", name: "CLI" },
    title: "Backup done",
    text: null,
    priority: "normal",
    status: "open",
    revision: 1,
    expires_at: "2026-12-10T00:00:00Z",
    created_at: "2026-12-09T00:00:00Z",
    updated_at: "2026-12-09T00:00:00Z",
    links: [],
    tags: [],
    tone: "neutral",
    ...over,
  };
}

function post(over: Partial<PostWriteResult> = {}): PostWriteResult {
  return { ...basePost(), outcome: "created", ignored_tags: [], ...over };
}

interface Sent {
  readonly body: Record<string, unknown>;
  readonly idempotencyKey: string | null;
}

/** `GET /v1/key` with the given key info, `POST /v1/posts` echoing the request into a post, and resolve. */
function postsApi(
  info = ONE_CHANNEL,
  answer: (body: Record<string, unknown>, n: number) => Response | Promise<Response> = (body) =>
    json(
      201,
      post({
        title: String(body.title),
        channel_id: typeof body.channel_id === "string" ? body.channel_id : PAYMENTS,
      }),
    ),
) {
  const sent: Sent[] = [];
  const handler: Handler = async (request) => {
    const path = new URL(request.url).pathname;
    if (request.headers.get("Authorization") !== `Bearer ${LIVE_KEY}`)
      return problem(401, "invalid_api_key", "The API key is not valid.");
    if (path === "/v1/key") return json(200, info);
    if (path === "/v1/posts" && request.method === "POST") {
      const body = (await request.json()) as Record<string, unknown>;
      sent.push({ body, idempotencyKey: request.headers.get("Idempotency-Key") });
      return answer(body, sent.length);
    }
    return problem(404, "not_found", "Not found.");
  };
  return { handler, sent };
}

function setup(
  api: Handler,
  over: Parameters<typeof fakeRuntime>[0] = {},
  env: Record<string, string> = {},
) {
  return fakeRuntime({ api, ...over, env: { BEEPY_API_KEY: LIVE_KEY, ...env } });
}

const paths = (requests: Request[]) =>
  requests.map((r) => `${r.method} ${new URL(r.url).pathname}`);

describe("global --quiet and --debug", () => {
  it("--quiet prints nothing on success; an error still shows on stderr", async () => {
    const api = postsApi();
    const { rt } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["send", "Backup done", "-q"], io, rt)).toBe(0);
    expect(io.stdout() + io.stderr()).toBe("");
    const bad = fakeRuntime({
      api: api.handler,
      env: { BEEPY_API_KEY: `${LIVE_KEY}0` },
    });
    const io2 = recordingIo();
    expect(await run(["--quiet", "send", "Backup done"], io2, bad.rt)).not.toBe(0);
    expect(io2.stderr()).not.toBe("");
  });

  it("--quiet keeps the --json object", async () => {
    const api = postsApi();
    const { rt } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["send", "Backup done", "--quiet", "--json"], io, rt)).toBe(0);
    expect(JSON.parse(io.stdout())).toMatchObject({ id: POST_ID });
  });

  it("--debug (or BEEPY_DEBUG=1) prints one line per request: no key, no query", async () => {
    const api = postsApi();
    for (const [args, env] of [
      [["send", "Backup done", "--debug"], {}],
      [["send", "Backup done"], { BEEPY_DEBUG: "1", HTTPS_PROXY: "http://user:pw@proxy:8080" }],
    ] as const) {
      const { rt } = setup(api.handler, {}, env);
      const io = recordingIo();
      expect(await run(args, io, rt)).toBe(0);
      const lines = io
        .stderr()
        .split("\n")
        .filter((l) => l.startsWith("debug: "));
      expect(lines[0]).toMatch(/^debug: beepy-cli .*; proxy variable: (none|HTTPS_PROXY)$/);
      expect(lines.slice(1)).toEqual([
        expect.stringMatching(/^debug: GET https:\/\/[^ ?]+\/v1\/key → 200 in \d+ ms$/),
        expect.stringMatching(/^debug: POST https:\/\/[^ ?]+\/v1\/posts → 201 in \d+ ms$/),
      ]);
      expect(io.stderr()).not.toContain(LIVE_KEY);
      expect(io.stderr()).not.toContain("pw@");
    }
  });

  it("--debug names a failed request with its reason; the error says it in words", async () => {
    const { rt } = setup(() =>
      Promise.reject(new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } })),
    );
    const io = recordingIo();
    expect(await run(["send", "Backup done", "--debug"], io, rt)).not.toBe(0);
    expect(io.stderr()).toMatch(/debug: GET \S+\/v1\/key → no answer after \d+ ms \(ENOTFOUND\)/);
    expect(io.stderr()).toContain("address not found in DNS: ENOTFOUND");
  });
});

describe("beepy send", () => {
  it("sends the title and text with an idempotency key and says where the post went", async () => {
    const api = postsApi();
    const { rt, requests } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["send", "Backup done", "12 GB in 4m 05s"], io, rt)).toBe(0);
    expect(io.stdout()).toBe(`✓ Sent "Backup done" to Hugsy › #Payments\n  Post ${POST_ID}\n`);
    expect(io.stderr()).toBe("");
    expect(api.sent[0]?.body).toEqual({ title: "Backup done", text: "12 GB in 4m 05s" });
    expect(api.sent[0]?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(paths(requests)).toEqual(["GET /v1/key", "POST /v1/posts"]);
    expect(io.stdout() + io.stderr()).not.toContain(LIVE_KEY);
  });

  it("reads a piped stdin: the first line is the title when there is no title argument", async () => {
    const api = postsApi();
    const { rt } = setup(api.handler, {
      stdinIsPiped: true,
      readStdin: () => Promise.resolve("Backup done\n12 GB in 4m 05s\n"),
    });
    expect(await run(["send"], recordingIo(), rt)).toBe(0);
    expect(api.sent[0]?.body).toEqual({ title: "Backup done", text: "12 GB in 4m 05s" });
  });

  it("never reads stdin under a title argument, so an open pipe nobody closes does not hang", async () => {
    const api = postsApi();
    let reads = 0;
    const { rt } = setup(api.handler, {
      stdinIsPiped: true,
      readStdin: () => {
        reads += 1;
        return new Promise<string>(() => undefined);
      },
    });
    expect(await run(["send", "Disk almost full"], recordingIo(), rt)).toBe(0);
    expect(api.sent[0]?.body).toEqual({ title: "Disk almost full" });
    expect(await run(["send", "Disk almost full", "see df"], recordingIo(), rt)).toBe(0);
    expect(api.sent[1]?.body).toEqual({ title: "Disk almost full", text: "see df" });
    expect(reads).toBe(0);
  });

  it("reads stdin into the body with --body -, under a title argument", async () => {
    const api = postsApi();
    let reads = 0;
    const { rt } = setup(api.handler, {
      stdinIsPiped: true,
      readStdin: () => {
        reads += 1;
        return Promise.resolve("Filesystem 93%\n");
      },
    });
    expect(await run(["send", "Disk almost full", "--body", "-"], recordingIo(), rt)).toBe(0);
    expect(api.sent[0]?.body).toEqual({ title: "Disk almost full", body: "Filesystem 93%\n" });
    expect(reads).toBe(1);
  });

  it("sends every option the API takes", async () => {
    const api = postsApi(keyInfo());
    const dir = mkdtempSync(join(tmpdir(), "beepy-send-"));
    writeFileSync(join(dir, "build.log"), "step 1 ok\nstep 2 failed\n");
    const { rt } = setup(api.handler);
    const io = recordingIo();
    const code = await run(
      [
        "send",
        "Build failed",
        "--channel",
        "deploys",
        "--priority",
        "urgent",
        "--tone",
        "error",
        "--tag",
        "ci",
        "--tag",
        "web",
        "--url",
        "https://ci.example.com/1",
        "--event",
        "build.failed",
        "--collapse-key",
        "build:web",
        "--expires-in",
        "4h",
        "--body",
        `@${join(dir, "build.log")}`,
        "--body-type",
        "log",
        "--idempotency-key",
        "build-4821",
      ],
      io,
      rt,
    );
    expect(code).toBe(0);
    expect(api.sent[0]).toEqual({
      idempotencyKey: "build-4821",
      body: {
        title: "Build failed",
        channel_id: DEPLOYS,
        priority: "urgent",
        tone: "error",
        tags: ["ci", "web"],
        url: "https://ci.example.com/1",
        event: "build.failed",
        collapse_key: "build:web",
        expires_in: 14_400,
        body: "step 1 ok\nstep 2 failed\n",
        body_type: "log",
      },
    });
    expect(io.stdout()).toContain(`✓ Sent "Build failed" to Hugsy › #Deploys\n`);
  });

  it("shows the tone after the result line, coloured in a colour terminal", async () => {
    const api = postsApi(ONE_CHANNEL, (body) =>
      json(201, post({ title: String(body.title), tone: body.tone as PostWriteResult["tone"] })),
    );
    const { rt } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["send", "Deploy finished", "--tone", "success"], io, rt)).toBe(0);
    expect(io.stdout()).toContain(`✓ Sent "Deploy finished" to Hugsy › #Payments  ● success\n`);
    const { rt: colour } = setup(api.handler, {}, { COLORTERM: "truecolor", COLORFGBG: "0;15" });
    const tty = recordingIo(true);
    expect(await run(["send", "Deploy finished", "--tone", "success"], tty, colour)).toBe(0);
    expect(tty.stdout()).toContain(
      '\x1b[38;2;19;119;56m✓\x1b[39m \x1b[1mSent\x1b[22m "Deploy finished" to \x1b[38;2;38;77;131mHugsy › #Payments\x1b[39m',
    );
    expect(tty.stdout()).toContain(
      "\x1b[38;2;19;119;56m●\x1b[39m \x1b[38;2;84;91;101msuccess\x1b[39m",
    );
    const { rt: noColor } = setup(api.handler, {}, { NO_COLOR: "1", COLORTERM: "truecolor" });
    const plain = recordingIo(true);
    expect(await run(["send", "Deploy finished", "--tone", "warning"], plain, noColor)).toBe(0);
    expect(plain.stdout() + plain.stderr()).not.toContain("\x1b[");
  });

  it("asks for --channel when the key reaches more than one, before sending anything", async () => {
    const api = postsApi(keyInfo());
    const { rt, requests } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["send", "Backup done"], io, rt)).toBe(64);
    expect(io.stderr()).toBe(
      "✗ This key reaches several channels: choose one with --channel <channel>.\n" +
        "  Channels: Payments, Deploys\n",
    );
    expect(paths(requests)).toEqual(["GET /v1/key"]);
    const asJson = recordingIo();
    expect(await run(["send", "Backup done", "--json"], asJson, rt)).toBe(64);
    expect(JSON.parse(asJson.stdout())).toMatchObject({
      code: "channel_required",
      channels: ["Payments", "Deploys"],
    });
  });

  it("with --json and a channel id prints the API answer as is, without reading the key first", async () => {
    const api = postsApi(keyInfo());
    const { rt, requests } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["send", "Backup done", "--channel", DEPLOYS, "--json"], io, rt)).toBe(0);
    expect(JSON.parse(io.stdout())).toEqual(post({ channel_id: DEPLOYS }));
    expect(paths(requests)).toEqual(["POST /v1/posts"]);
  });

  it("names the channel by id when this run does not know its name", async () => {
    const all = keyInfo({ channel_access: "all", channels: null });
    const api = postsApi(all);
    const { rt } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["send", "Backup done", "--channel", DEPLOYS], io, rt)).toBe(0);
    expect(io.stdout()).toContain(` › channel ${DEPLOYS}\n`);
    const byName = recordingIo();
    expect(await run(["send", "Backup done", "--channel", "Deploys"], byName, rt)).toBe(64);
    expect(byName.stderr()).toContain(
      "may not list them.\n  Pass the channel ID from the web dashboard with --channel.\n",
    );
  });

  it("finds a channel by name in the channel list when the key reaches all and may list them", async () => {
    const reader = keyInfo({
      channel_access: "all",
      channels: null,
      scopes: ["posts:write", "channels:read"],
    });
    const api = postsApi(reader);
    const channel = (id: string, name: string) => ({
      id,
      code: "482177305190",
      type: "api",
      recipients: "team",
      name,
      paused: null,
      created_at: "2026-11-20T09:00:00Z",
    });
    const pages: Handler = (request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/v1/channels") return api.handler(request);
      expect(url.searchParams.get("type")).toBe("api");
      return url.searchParams.get("cursor") === "p2"
        ? json(200, { data: [channel(DEPLOYS, "Deploys")], next_cursor: null })
        : json(200, { data: [channel(PAYMENTS, "Payments")], next_cursor: "p2" });
    };
    const { rt, requests } = setup(pages);
    const io = recordingIo();
    expect(await run(["send", "Backup done", "--channel", "Deploys"], io, rt)).toBe(0);
    expect(api.sent[0]?.body).toMatchObject({ channel_id: DEPLOYS });
    expect(io.stdout()).toContain('✓ Sent "Backup done" to Hugsy › #Deploys\n');
    expect(paths(requests)).toEqual([
      "GET /v1/key",
      "GET /v1/channels",
      "GET /v1/channels",
      "POST /v1/posts",
    ]);
  });

  it("says when the post was updated, unchanged, a duplicate, or a test", async () => {
    const outcomes: Partial<PostWriteResult>[] = [
      { outcome: "updated", revision: 3 },
      { outcome: "unchanged", revision: 3 },
      { outcome: "duplicate" },
      { dry_run: true },
    ];
    const lines: string[] = [];
    for (const outcome of outcomes) {
      const { rt } = setup(postsApi(ONE_CHANNEL, () => json(200, post(outcome))).handler);
      const io = recordingIo();
      expect(await run(["send", "Backup done"], io, rt)).toBe(0);
      lines.push(io.stdout());
    }
    expect(lines[0]).toContain('✓ Updated "Backup done" in Hugsy › #Payments, revision 3\n');
    expect(lines[1]).toContain('✓ Already up to date: "Backup done" in Hugsy › #Payments\n');
    expect(lines[2]).toBe(
      [
        '! Not sent again: "Backup done"',
        "  The same post went to Hugsy › #Payments less than a minute ago, so Beepy did",
        "  not send it again. To send it anyway, wait a minute or change the title or",
        "  text.",
        `  Post ${POST_ID}`,
        "",
      ].join("\n"),
    );
    expect(lines[3]).toBe(
      `✓ Sent "Backup done" to Hugsy › #Payments\n  Post ${POST_ID}\n  Test key: nothing is delivered.\n`,
    );
  });

  it("explains a duplicate within the terminal width and in --json keeps the API answer", async () => {
    const api = postsApi(ONE_CHANNEL, () => json(200, post({ outcome: "duplicate" })));
    const { rt } = setup(api.handler);
    const narrow = { ...recordingIo(), columns: 40 };
    expect(await run(["send", "Backup done"], narrow, rt)).toBe(0);
    const why = narrow.stdout().split("\n").slice(1, -2); // between the result line and the post id
    expect(why.length).toBeGreaterThan(2);
    expect(why.every((line) => line.length <= 40 && line.startsWith("  "))).toBe(true);
    expect(why.join(" ").replace(/ +/g, " ")).toContain(
      "wait a minute or change the title or text.",
    );
    const asJson = recordingIo();
    expect(await run(["--json", "send", "Backup done"], asJson, rt)).toBe(0);
    expect(JSON.parse(asJson.stdout())).toMatchObject({ outcome: "duplicate", id: POST_ID });
  });

  it("says when a reused idempotency key brought back an earlier answer", async () => {
    const api = postsApi(ONE_CHANNEL, () => json(201, post(), { "Idempotent-Replayed": "true" }));
    const { rt } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["send", "Backup done", "--idempotency-key", "nightly-1"], io, rt)).toBe(0);
    expect(io.stdout()).toContain("to Hugsy › #Payments with this idempotency key\n");
  });

  it("warns about tags the API left out", async () => {
    const api = postsApi(ONE_CHANNEL, () =>
      json(
        201,
        post({
          tags: ["ci"],
          ignored_tags: [
            { tag: "Not A Tag", reason: "invalid" },
            { tag: null, reason: "too_many" },
          ],
        }),
      ),
    );
    const { rt } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["send", "Backup done", "--tag", "ci", "--tag", "Not A Tag"], io, rt)).toBe(0);
    expect(io.stderr()).toBe(
      '! Tag "Not A Tag" left out: a tag takes a-z 0-9 . _ - only, up to 32.\n' +
        '! Tag "(not text)" left out: a post takes at most 5 tags.\n',
    );
  });

  it("refuses more than 5 tags with exit 64 and calls no API, with --json too", async () => {
    const api = postsApi(ONE_CHANNEL, () => json(201, post()));
    const { rt, requests } = setup(api.handler);
    const tags = ["a", "b", "c", "d", "e", "f"].flatMap((tag) => ["--tag", tag]);
    const io = recordingIo();
    expect(await run(["send", "Backup done", ...tags], io, rt)).toBe(64);
    expect(io.stderr()).toContain("Up to 5 tags (--tag) are taken, not 6.");
    const json64 = recordingIo();
    expect(await run(["--json", "send", "Backup done", ...tags], json64, rt)).toBe(64);
    expect(JSON.parse(json64.stdout())).toMatchObject({ code: "tags_too_many" });
    expect(requests).toEqual([]);
  });

  it("keeps long titles inside 80 columns and strips control characters from the answer", async () => {
    const api = postsApi(ONE_CHANNEL, () =>
      json(201, post({ title: `Deploy \x1b[2J${"x".repeat(150)}`, tone: "info" })),
    );
    const { rt } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["send", "Deploy"], io, rt)).toBe(0);
    const [first = ""] = io.stdout().split("\n");
    expect(first).not.toContain("\x1b");
    expect(first.length).toBe(80);
    expect(first).toMatch(/^✓ Sent "Deploy \[2Jx+…" to Hugsy › #Payments {2}● info$/);
  });

  it("tries again with the same idempotency key when the API cannot be reached", async () => {
    let calls = 0;
    const api = postsApi(ONE_CHANNEL, () => {
      calls += 1;
      if (calls === 1) throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      return json(201, post());
    });
    const { rt } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["send", "Backup done"], io, rt)).toBe(0);
    expect(api.sent).toHaveLength(2);
    expect(api.sent[1]?.idempotencyKey).toBe(api.sent[0]?.idempotencyKey);
    expect(io.stderr()).toBe("! The API did not answer; trying again in 1s (try 2 of 3).\n");
    expect(io.stdout()).toContain('✓ Sent "Backup done"');
  });

  it("stops at a pause with exit 75 and does not try again", async () => {
    const api = postsApi(ONE_CHANNEL, () =>
      json(
        503,
        {
          type: "https://api.beepy.io/problems/feature_paused",
          title: "Paused.",
          status: 503,
          code: "feature_paused",
          request_id: "req-9",
          detail: "Sending is paused for a few minutes.",
        },
        { "Retry-After": "5" },
      ),
    );
    const { rt } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["send", "Backup done"], io, rt)).toBe(75);
    expect(api.sent).toHaveLength(1);
    expect(io.stderr()).toContain("‖ Sending is paused for a few minutes.");
  });

  it("shows the API's field errors and the command's own advice", async () => {
    const invalid = postsApi(ONE_CHANNEL, () =>
      json(422, {
        type: "https://api.beepy.io/problems/validation_failed",
        title: "The request is not valid.",
        status: 422,
        code: "validation_failed",
        request_id: "req-2",
        errors: [{ field: "text", code: "too_long", message: "The text is too long." }],
      }),
    );
    const { rt } = setup(invalid.handler);
    const io = recordingIo();
    expect(await run(["send", "Backup done", "long"], io, rt)).toBe(1);
    expect(io.stderr()).toBe(
      "✗ The request is not valid. (422 validation_failed)\n" +
        "  text: The text is too long.\n" +
        "  Request ID: req-2\n",
    );
    const missing = postsApi(ONE_CHANNEL, () => problem(404, "not_found", "Not found."));
    const { rt: rt404 } = setup(missing.handler);
    const io404 = recordingIo();
    expect(await run(["send", "Hi", "--channel", DEPLOYS], io404, rt404)).toBe(1);
    expect(io404.stderr()).toContain(
      "  The channel does not exist, or this key does not reach it.\n",
    );
  });

  it("refuses wrong values before any call, with exit 64", async () => {
    const api = postsApi();
    const { rt, requests } = setup(api.handler);
    const cases = [
      ["send", "Hi", "--url", "http://ci.example.com"],
      ["send", "Hi", "--expires-in", "30s"],
      ["send", "Hi", "--priority", "loud"],
      ["send", "Hi", "--idempotency-key", "has space"],
      ["send"],
    ];
    for (const args of cases) {
      const io = recordingIo();
      expect(await run(args, io, rt)).toBe(64);
      expect(io.stderr()).not.toBe("");
    }
    expect(requests).toHaveLength(0);
  });

  it("needs a key", async () => {
    const { rt, requests } = fakeRuntime({ api: postsApi().handler });
    const io = recordingIo();
    expect(await run(["send", "Hi"], io, rt)).toBe(1);
    expect(io.stderr()).toBe("✗ Not signed in.\n  Run beepy login, or set BEEPY_API_KEY.\n");
    expect(requests).toHaveLength(0);
  });
});

describe("texts", () => {
  it("keeps every fixed error line inside 80 columns with its symbol", () => {
    const long = Object.entries(messages.errors).filter(
      ([, text]) => typeof text === "string" && `✗ ${text}`.length > 80,
    );
    expect(long).toEqual([]);
  });
});

describe("beepy resolve", () => {
  function resolveApi(answer: () => Response) {
    const keys: (string | null)[] = [];
    const handler: Handler = (request) => {
      const path = new URL(request.url).pathname;
      if (path === `/v1/posts/${POST_ID}/resolve` && request.method === "POST") {
        keys.push(request.headers.get("Idempotency-Key"));
        return answer();
      }
      return problem(404, "not_found", "Not found.");
    };
    return { handler, keys };
  }
  const resolved = (over: Partial<Post> = {}): Post =>
    basePost({
      title: "Disk almost full",
      status: "resolved",
      resolved_at: "2026-12-09T00:05:00Z",
      resolved_by: { type: "api_key", id: null, name: "CLI" },
      ...over,
    });

  it("resolves a post without an idempotency key (the call is safe to repeat)", async () => {
    const api = resolveApi(() => json(200, resolved()));
    const { rt, requests } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["resolve", POST_ID.toUpperCase()], io, rt)).toBe(0);
    expect(io.stdout()).toBe(`✓ Resolved "Disk almost full"\n  Post ${POST_ID}\n`);
    expect(api.keys[0]).toBeNull();
    expect(paths(requests)).toEqual([`POST /v1/posts/${POST_ID}/resolve`]);
  });

  it("says who resolved it when a person did", async () => {
    const api = resolveApi(() =>
      json(200, resolved({ resolved_by: { type: "user", id: null, name: "Dana W." } })),
    );
    const { rt } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["resolve", POST_ID], io, rt)).toBe(0);
    expect(io.stdout()).toContain(`  Post ${POST_ID} · resolved by Dana W.\n`);
  });

  it("prints the post as is with --json", async () => {
    const api = resolveApi(() => json(200, resolved()));
    const { rt } = setup(api.handler);
    const io = recordingIo();
    expect(await run(["resolve", POST_ID, "--json"], io, rt)).toBe(0);
    expect(JSON.parse(io.stdout())).toEqual(resolved());
  });

  it("refuses what is not a post id, and explains a 404", async () => {
    const api = resolveApi(() => problem(404, "not_found", "Not found."));
    const { rt, requests } = setup(api.handler);
    const bad = recordingIo();
    expect(await run(["resolve", "42"], bad, rt)).toBe(64);
    expect(bad.stderr()).toBe('✗ "42" is not a post ID (beepy send prints the ID of each post).\n');
    expect(requests).toHaveLength(0);
    const io = recordingIo();
    expect(await run(["resolve", POST_ID], io, rt)).toBe(1);
    expect(io.stderr()).toBe(
      "✗ Not found. (404 not_found)\n" +
        "  A key resolves only the posts it sent, unless it may resolve or trash any post.\n" +
        "  Request ID: req-1\n",
    );
  });
});
